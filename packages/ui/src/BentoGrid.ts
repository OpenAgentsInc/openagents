import type { Html } from "effect/ui/html"
import type { UiSlot } from "./types.ts"
import { checkWordBudget } from "./WordBudget.ts"

/**
 * Darklit Bento Grid layout container.
 *
 * Supports canonical asymmetric bento presets (matching 3-column tall-sides,
 * 2-row 4+2 / 2+4 staggered, 2-row 3+3 / 2+2+2, 2x2 spotlight, feature split,
 * quad, dense 4-column metrics, and custom column grids) with container-query
 * responsiveness so viewport switches work inside both pages and `/library`.
 */

export type BentoGridPreset =
  | "three-column"
  | "two-row-asymmetric"
  | "three-row-asymmetric"
  | "two-row-three-col"
  | "feature-split"
  | "spotlight"
  | "quad"
  | "dense-metrics"
  | "custom"

export type BentoGridGap = "tight" | "default" | "relaxed"
export type BentoGridAlign = "start" | "center"
export type BentoGridMaxWidth = "narrow" | "default" | "wide" | "full"

export interface BentoGridOptions<Msg, R = never> {
  /** Named mosaic layout preset. Defaults to `three-column`. */
  readonly preset?: BentoGridPreset | undefined
  /** Explicit desktop column count when `preset` is `custom`. */
  readonly columns?: 2 | 3 | 4 | 6 | undefined
  /** Optional muted category line above the section heading. At most 4 words. */
  readonly eyebrow?: string | undefined
  /** Optional section heading. At most 8 words. */
  readonly heading?: string | undefined
  /** Header text alignment. Defaults to `start`. */
  readonly align?: BentoGridAlign | undefined
  /** Spacing between bento tiles: `tight` (8px), `default` (12px), `relaxed` (16px). */
  readonly gap?: BentoGridGap | undefined
  /** Maximum container width. Defaults to `default` (1120px). */
  readonly maxWidth?: BentoGridMaxWidth | undefined
  /** `BentoCard` children (or custom tiles). */
  readonly children: UiSlot<Msg, R> | ReadonlyArray<UiSlot<Msg, R>>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const BENTO_GRID_EYEBROW_WORDS = 4
export const BENTO_GRID_HEADING_WORDS = 8

export const BentoGrid = <Msg, R = never>(h: Html.H<Msg>, options: BentoGridOptions<Msg, R>) => {
  checkWordBudget("BentoGrid", "eyebrow", options.eyebrow, BENTO_GRID_EYEBROW_WORDS)
  checkWordBudget("BentoGrid", "heading", options.heading, BENTO_GRID_HEADING_WORDS)

  const preset: BentoGridPreset = options.preset ?? "three-column"
  const gap: BentoGridGap = options.gap ?? "default"
  const align: BentoGridAlign = options.align ?? "start"
  const maxWidth: BentoGridMaxWidth = options.maxWidth ?? "default"
  const items: ReadonlyArray<UiSlot<Msg, R>> = Array.isArray(options.children)
    ? (options.children as ReadonlyArray<UiSlot<Msg, R>>)
    : [options.children as UiSlot<Msg, R>]
  const hasHeader = options.eyebrow !== undefined || options.heading !== undefined

  return h.section
    .class(options.className ? `oa-bento-section ${options.className}` : "oa-bento-section")
    .attrs({
      "data-max-width": maxWidth,
      "data-testid": options.testId
    })
    .children(
      hasHeader
        ? h.header
          .class("oa-bento-header")
          .attrs({ "data-align": align })
          .children(
            options.eyebrow !== undefined ? h.p.class("oa-bento-eyebrow").children(options.eyebrow) : null,
            options.heading !== undefined ? h.h2.class("oa-bento-heading").children(options.heading) : null
          )
        : null,
      h.div
        .class("oa-bento-grid")
        .attrs({
          "data-preset": preset,
          "data-gap": gap,
          "data-columns": preset === "custom" && options.columns !== undefined ? String(options.columns) : undefined
        })
        .children(...items)
    )
}
