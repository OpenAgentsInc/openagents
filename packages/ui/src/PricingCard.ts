import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"
import type { UiSlot } from "./types.ts"
import { checkWordBudget } from "./WordBudget.ts"

/**
 * Reusable Darklit v2 Pricing primitives (Linear-inspired minimal hairline layout):
 *   - `PricingTierCard`: single plan tier card (featured or standard)
 *   - `PricingTierGrid`: container-query responsive joined strip or card grid
 *   - `PricingComparisonTable`: void-native sticky-header feature matrix with
 *     vertical column hairlines, row hover washes, check-circle + qualifier cells,
 *     and aligned bottom tier CTAs
 *   - `PricingFaq`: responsive two-column FAQ definition list
 *   - `PricingClosingCta`: centered editorial display CTA band
 *
 * Uses Darklit tokens exclusively (`#000000` void, surface-0/1/2/3, 1px hairlines,
 * 8/12/18/9999px radii, outline icons only, zero shadows, zero gradients, USD only).
 */

export type PricingCardTone = "surface-1" | "surface-0"
export type PricingGridAlign = "start" | "center"
export type PricingGridColumns = 2 | 3 | 4
export type PricingGridVariant = "joined" | "cards"

export interface PricingCardCta<Msg> {
  /** At most 3 words: `Download`, `Get started`, `Contact sales`. */
  readonly label: string
  readonly href?: string | undefined
  readonly onPress?: Msg | undefined
  readonly testId?: string | undefined
}

export interface PricingTierCardOptions<Msg> {
  readonly key?: string | undefined
  /** Tier name, e.g. `Free / Local`, `Pro`, `Enterprise`. At most 4 words. */
  readonly name: string
  /** Optional single quiet badge, e.g. `Most popular`. At most 3 words. */
  readonly badge?: string | undefined
  /** Emphasizes this tier with elevated surface and inverted primary pill CTA. */
  readonly featured?: boolean | undefined
  /** Concise tier summary. At most 16 words. */
  readonly summary: string
  /** Tabular price display, e.g. `$0`, `USD credits`, `Custom`. */
  readonly price: string
  /** Optional billing cadence beside price, e.g. `forever`, `pay as you go`. */
  readonly cadence?: string | undefined
  /** Primary action link or button for this tier. */
  readonly cta: PricingCardCta<Msg>
  /** Optional quiet sub-link under the CTA, e.g. `or contact sales`. */
  readonly secondaryLink?: { readonly prefix?: string | undefined; readonly label: string; readonly href: string } | undefined
  /** Feature bullet list rendered with outline check-circle icons. */
  readonly features: ReadonlyArray<string>
  /** Card surface tier. Defaults to `surface-1`. */
  readonly tone?: PricingCardTone | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const PRICING_NAME_WORDS = 4
export const PRICING_BADGE_WORDS = 3
export const PRICING_SUMMARY_WORDS = 16
export const PRICING_CTA_WORDS = 3

const renderPillCta = <Msg>(
  h: Html.H<Msg>,
  cta: PricingCardCta<Msg>,
  className: string,
  featured?: boolean
) => {
  const attrs = {
    "data-featured": featured ? "true" : undefined,
    "data-testid": cta.testId
  }
  if (cta.href !== undefined) {
    return h.a
      .class(className)
      .attrs({ ...attrs, href: cta.href })
      .children(cta.label)
  }
  const button = h.button
    .class(className)
    .attrs({ ...attrs, type: "button" })
    .children(cta.label)
  return cta.onPress !== undefined ? button.on("click", cta.onPress) : button
}

export const PricingTierCard = <Msg>(h: Html.H<Msg>, options: PricingTierCardOptions<Msg>) => {
  checkWordBudget("PricingTierCard", "name", options.name, PRICING_NAME_WORDS)
  checkWordBudget("PricingTierCard", "badge", options.badge, PRICING_BADGE_WORDS)
  checkWordBudget("PricingTierCard", "summary", options.summary, PRICING_SUMMARY_WORDS)
  checkWordBudget("PricingTierCard", "cta", options.cta.label, PRICING_CTA_WORDS)

  const featured = options.featured === true
  const tone: PricingCardTone = options.tone ?? "surface-1"

  const article = h.article
    .class(options.className ? `oa-pricing-card ${options.className}` : "oa-pricing-card")
    .attrs({
      "data-tone": tone,
      "data-featured": featured ? "true" : undefined,
      "data-testid": options.testId
    })
    .children(
      h.div.class("oa-pricing-card-head").children(
        h.h3.class("oa-pricing-card-name").children(options.name),
        options.badge !== undefined
          ? h.span.class("oa-pricing-card-badge").children(options.badge)
          : null
      ),
      h.p.class("oa-pricing-card-price-row").children(
        h.span.class("oa-pricing-card-price").children(options.price),
        options.cadence !== undefined
          ? h.span.class("oa-pricing-card-cadence").children(options.cadence)
          : null
      ),
      h.p.class("oa-pricing-card-summary").children(options.summary),
      h.ul.class("oa-pricing-card-list").children(
        ...options.features.map((feature, index) =>
          h.li.key(`feat-${index}`).class("oa-pricing-card-item").children(
            Icon(h, { name: "check-circle", size: 16, className: "oa-pricing-card-check" }),
            h.span(feature)
          )
        )
      ),
      h.div.class("oa-pricing-card-actions").children(
        renderPillCta(h, options.cta, "oa-pricing-card-cta", featured),
        options.secondaryLink !== undefined
          ? h.p.class("oa-pricing-card-sublink").children(
            options.secondaryLink.prefix !== undefined ? `${options.secondaryLink.prefix} ` : null,
            h.a.attrs({ href: options.secondaryLink.href }).children(options.secondaryLink.label)
          )
          : null
      )
    )

  return options.key !== undefined ? article.key(options.key) : article
}

// ---------------------------------------------------------------------------
// PricingTierGrid
// ---------------------------------------------------------------------------

export interface PricingTierGridOptions<Msg, R = never> {
  /** Optional muted eyebrow above the heading. At most 4 words. */
  readonly eyebrow?: string | undefined
  /** Optional section heading. At most 8 words. */
  readonly heading?: string | undefined
  /** Optional supporting subhead. At most 24 words. */
  readonly subhead?: string | undefined
  /** Header alignment. Defaults to `center`. */
  readonly align?: PricingGridAlign | undefined
  /** Desktop column count. Defaults to `3`. */
  readonly columns?: PricingGridColumns | undefined
  /** Visual framing: `joined` (Linear seamless strip) or `cards` (separated cards). Defaults to `joined`. */
  readonly variant?: PricingGridVariant | undefined
  /** `PricingTierCard` children. */
  readonly children: ReadonlyArray<UiSlot<Msg, R>>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const PricingTierGrid = <Msg, R = never>(
  h: Html.H<Msg>,
  options: PricingTierGridOptions<Msg, R>
) => {
  checkWordBudget("PricingTierGrid", "eyebrow", options.eyebrow, 4)
  checkWordBudget("PricingTierGrid", "heading", options.heading, 8)
  const align: PricingGridAlign = options.align ?? "center"
  const columns: PricingGridColumns = options.columns ?? 3
  const variant: PricingGridVariant = options.variant ?? "joined"
  const hasHeader =
    options.eyebrow !== undefined || options.heading !== undefined || options.subhead !== undefined

  return h.section
    .class(options.className ? `oa-pricing-grid-section ${options.className}` : "oa-pricing-grid-section")
    .attrs({ "data-testid": options.testId })
    .children(
      hasHeader
        ? h.header
          .class("oa-pricing-grid-header")
          .attrs({ "data-align": align })
          .children(
            options.eyebrow !== undefined ? h.p.class("oa-pricing-grid-eyebrow").children(options.eyebrow) : null,
            options.heading !== undefined ? h.h2.class("oa-pricing-grid-heading").children(options.heading) : null,
            options.subhead !== undefined ? h.p.class("oa-pricing-grid-subhead").children(options.subhead) : null
          )
        : null,
      h.div
        .class("oa-pricing-grid")
        .attrs({ "data-columns": String(columns), "data-variant": variant })
        .children(...options.children)
    )
}

// ---------------------------------------------------------------------------
// PricingComparisonTable (Linear void-native sticky feature matrix)
// ---------------------------------------------------------------------------

export type PricingComparisonCellValue =
  | boolean
  | string
  | {
      readonly included: boolean
      readonly label: string
      readonly underlined?: boolean | undefined
    }

export interface PricingComparisonRowSpec {
  readonly feature: string
  /** Optional subtle info hint shown via an outline info glyph with title tooltip. */
  readonly hint?: string | undefined
  /** One cell value per tier column. */
  readonly values: ReadonlyArray<PricingComparisonCellValue>
}

export interface PricingComparisonGroupSpec {
  /** Omit title on the first group to render top summary rows directly below the sticky header. */
  readonly title?: string | undefined
  /** Optional quiet link beside the category title, e.g. `Full API docs`. */
  readonly link?: { readonly label: string; readonly href: string } | undefined
  readonly rows: ReadonlyArray<PricingComparisonRowSpec>
}

export interface PricingComparisonFooterCta<Msg> extends PricingCardCta<Msg> {
  readonly featured?: boolean | undefined
  readonly secondaryLink?: { readonly prefix?: string | undefined; readonly label: string; readonly href: string } | undefined
}

export interface PricingComparisonTableOptions<Msg> {
  readonly featureHeader?: string | undefined
  readonly tiers: ReadonlyArray<string>
  readonly groups: ReadonlyArray<PricingComparisonGroupSpec>
  /** Optional aligned bottom CTA pill row rendered under each tier column. */
  readonly footerCtas?: ReadonlyArray<PricingComparisonFooterCta<Msg>> | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

const renderComparisonCell = <Msg>(
  h: Html.H<Msg>,
  val: PricingComparisonCellValue,
  tierName: string
) => {
  if (val === true) {
    return h.span.class("oa-pricing-compare-val").children(
      Icon(h, { name: "check-circle", size: 16, className: "oa-pricing-compare-check" }),
      h.span.class("oa-sr-only").children(`Included in ${tierName}`)
    )
  }
  if (val === false) {
    return h.span.class("oa-pricing-compare-val").children(
      Icon(h, { name: "x", size: 14, className: "oa-pricing-compare-cross" }),
      h.span.class("oa-sr-only").children(`Not included in ${tierName}`)
    )
  }
  if (typeof val === "string") {
    return h.span.class("oa-pricing-compare-val").children(
      Icon(h, { name: "check-circle", size: 16, className: "oa-pricing-compare-check" }),
      h.span.class("oa-pricing-compare-text").children(val)
    )
  }
  return h.span.class("oa-pricing-compare-val").children(
    val.included
      ? Icon(h, { name: "check-circle", size: 16, className: "oa-pricing-compare-check" })
      : Icon(h, { name: "x", size: 14, className: "oa-pricing-compare-cross" }),
    h.span
      .class("oa-pricing-compare-text")
      .attrs({ "data-underlined": val.underlined ? "true" : undefined })
      .children(val.label)
  )
}

export const PricingComparisonTable = <Msg>(
  h: Html.H<Msg>,
  options: PricingComparisonTableOptions<Msg>
) => {
  const colSpan = String(options.tiers.length + 1)

  const bodyRows = options.groups.flatMap((group, gIdx) => {
    const groupRow =
      group.title !== undefined
        ? [
            h.tr
              .key(`grp-${gIdx}`)
              .class("oa-pricing-compare-group")
              .attrs({ "data-first": gIdx === 0 ? "true" : undefined })
              .children(
                h.th.attrs({ colspan: colSpan, scope: "colgroup" }).children(
                  h.span.class("oa-pricing-compare-group-title").children(group.title),
                  group.link !== undefined
                    ? h.a
                      .class("oa-pricing-compare-group-link")
                      .attrs({ href: group.link.href })
                      .children(
                        h.span(group.link.label),
                        Icon(h, { name: "arrow-right", size: 14 })
                      )
                    : null
                )
              )
          ]
        : []

    const dataRows = group.rows.map((row, rIdx) =>
      h.tr.key(`row-${gIdx}-${rIdx}`).class("oa-pricing-compare-row").children(
        h.td.class("oa-pricing-compare-feature").children(
          h.span(row.feature),
          row.hint !== undefined
            ? h.span
              .class("oa-pricing-compare-hint")
              .attrs({ title: row.hint, "aria-label": row.hint })
              .children(Icon(h, { name: "info", size: 14 }))
            : null
        ),
        ...options.tiers.map((tierName, tIdx) =>
          h.td
            .key(`cell-${tIdx}`)
            .class("oa-pricing-compare-cell")
            .children(renderComparisonCell(h, row.values[tIdx] ?? false, tierName))
        )
      )
    )
    return [...groupRow, ...dataRows]
  })

  const footerRow =
    options.footerCtas !== undefined && options.footerCtas.length > 0
      ? h.tfoot.children(
        h.tr.class("oa-pricing-compare-foot").children(
          h.td.children(),
          ...options.footerCtas.map((cta, idx) =>
            h.td.key(`foot-${idx}`).class("oa-pricing-compare-foot-cell").children(
              renderPillCta(h, cta, "oa-pricing-compare-cta", cta.featured),
              cta.secondaryLink !== undefined
                ? h.p.class("oa-pricing-card-sublink").children(
                  cta.secondaryLink.prefix !== undefined ? `${cta.secondaryLink.prefix} ` : null,
                  h.a.attrs({ href: cta.secondaryLink.href }).children(cta.secondaryLink.label)
                )
                : null
            )
          )
        )
      )
      : null

  return h.section
    .class(options.className ? `oa-pricing-compare ${options.className}` : "oa-pricing-compare")
    .attrs({ "data-testid": options.testId })
    .children(
      h.div.class("oa-pricing-compare-wrap").children(
        h.table.class("oa-pricing-compare-table").children(
          h.thead.children(
            h.tr.children(
              h.th.attrs({ scope: "col" }).children(options.featureHeader ?? "Features"),
              ...options.tiers.map((tier, index) =>
                h.th.key(`th-${index}`).attrs({ scope: "col" }).children(tier)
              )
            )
          ),
          h.tbody.children(...bodyRows),
          footerRow
        )
      )
    )
}

// ---------------------------------------------------------------------------
// PricingFaq
// ---------------------------------------------------------------------------

export interface PricingFaqItemSpec {
  readonly question: string
  readonly answer: string
}

export interface PricingFaqOptions {
  readonly title?: string | undefined
  readonly subtitle?: string | undefined
  readonly items: ReadonlyArray<PricingFaqItemSpec>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const PricingFaq = <Msg>(h: Html.H<Msg>, options: PricingFaqOptions) => {
  checkWordBudget("PricingFaq", "title", options.title, 6)
  return h.section
    .class(options.className ? `oa-pricing-faq ${options.className}` : "oa-pricing-faq")
    .attrs({ "data-testid": options.testId })
    .children(
      options.title !== undefined || options.subtitle !== undefined
        ? h.div.class("oa-pricing-section-head").children(
          options.title !== undefined ? h.h2.class("oa-pricing-section-title").children(options.title) : null,
          options.subtitle !== undefined ? h.p.class("oa-pricing-section-sub").children(options.subtitle) : null
        )
        : null,
      h.dl.class("oa-pricing-faq-grid").children(
        ...options.items.map((item, index) =>
          h.div.key(`faq-${index}`).class("oa-pricing-faq-item").children(
            h.dt.class("oa-pricing-faq-q").children(item.question),
            h.dd.class("oa-pricing-faq-a").children(item.answer)
          )
        )
      )
    )
}

// ---------------------------------------------------------------------------
// PricingClosingCta (Linear bottom centered editorial CTA)
// ---------------------------------------------------------------------------

export interface PricingClosingCtaOptions<Msg> {
  /** First display line, e.g. `Built for autonomous work.` */
  readonly headline: string
  /** Optional second display line, e.g. `Available today.` */
  readonly secondLine?: string | undefined
  readonly primaryCta: PricingCardCta<Msg>
  readonly secondaryCta?: PricingCardCta<Msg> | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const PricingClosingCta = <Msg>(h: Html.H<Msg>, options: PricingClosingCtaOptions<Msg>) => {
  checkWordBudget("PricingClosingCta", "headline", options.headline, 8)
  checkWordBudget("PricingClosingCta", "secondLine", options.secondLine, 6)
  checkWordBudget("PricingClosingCta", "primaryCta", options.primaryCta.label, 3)
  checkWordBudget("PricingClosingCta", "secondaryCta", options.secondaryCta?.label, 3)

  return h.section
    .class(options.className ? `oa-pricing-closing ${options.className}` : "oa-pricing-closing")
    .attrs({ "data-testid": options.testId })
    .children(
      h.h2.class("oa-pricing-closing-heading").children(
        h.span.class("oa-pricing-closing-line").children(options.headline),
        options.secondLine !== undefined
          ? h.span.class("oa-pricing-closing-line").children(options.secondLine)
          : null
      ),
      h.div.class("oa-pricing-closing-actions").children(
        renderPillCta(h, options.primaryCta, "oa-pricing-closing-cta", true),
        options.secondaryCta !== undefined
          ? renderPillCta(h, options.secondaryCta, "oa-pricing-closing-cta", false)
          : null
      )
    )
}
